import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import {
    assertChooserInsideBoard,
    contrastRatio,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    paintedText,
    pgnFileCommands,
    recordClipboardWrites,
    selectFilesTreeRow,
    test,
    gameOpeningCommands,
    gameOpeningFixture,
    activeWorkspaceTab,
    whitePawnSquares,
    type MockScenario,
    waitForFontsSettled,
    playBoardMove,
    openLibraryDetailMenu,
} from "./fixtures";

// A wide, short window at 100% font with a file of many games: the shape in which the card's old
// fixed height left the game list two rows high and cut off the lower ranks and the move controls.
const repertoireFile = { ...filesWorkspaceFixture.pgnFile, gameCount: 21 };
const MIN_VISIBLE_GAME_ROWS = 4;
const GAME_ROW_HEIGHT_PX = 30;
// Covers 10 attempts × 3 animation frames each, plus a 2-frame margin for queued callbacks.
const SCROLL_SETTLE_FRAMES = 32;
// A row remounted by the virtualiser is back within one frame; more frames than that is a real loss.
const DETACHED_CELL_RETRIES = 3;
// The Library reads games and their headings four at a time, so with a 1 s heading delay a few
// pages passed while scrolling queue several seconds of reads ahead of the one a test waits for.
const HEADING_QUEUE_TIMEOUT_MS = 20_000;

async function expectLineTitle(row: Locator, name: string, idea: string) {
    await expect(row.getByText(name, { exact: true })).toBeVisible();
    const subtitle = row.getByText(idea, { exact: true });
    await expect(subtitle).toBeVisible();
    await expect(subtitle).toHaveAttribute("style", /color: var\(--mantine-color-dimmed\)/);
    await expect(row).not.toHaveText(/ - /);
}

async function openDragFile(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    repertoire = true,
) {
    const file = {
        ...repertoireFile,
        gameCount: 80,
        metadata: { type: repertoire ? "repertoire" : "game", tags: [] },
    };
    const games = Array.from({ length: file.gameCount }, (_, index) => {
        const section = index === 0 ? "First section" : index === 3 ? "Second section" : undefined;
        const headers = [
            { tag: "White", value: `White ${index + 1}` },
            { tag: "Black", value: `Black ${index + 1}` },
            ...(section ? [{ tag: "Section", value: section }] : []),
        ];
        const pgn = `${headers.map(({ tag, value }) => `[${tag} "${value}"]`).join("\n")}\n\n1. e4 c5 *`;
        return {
            game: {
                pgn,
                stamp: String(index + 1).padStart(64, "0"),
                revision: "drag-revision",
                present: true,
            },
            tokens: [
                ...headers.map((value) => ({ type: "Header", value })),
                { type: "San", value: "e4" },
                { type: "San", value: "c5" },
                { type: "Outcome", value: "*" },
            ],
        };
    });
    await mockScenario({
        commands: filesWorkspaceCommands([[file]], {
            read_games: { pgnGames: games.map(({ game }) => game) },
            read_game: { pgnGames: games.map(({ game }) => game) },
            file_revision: { result: "drag-revision" },
            lex_pgn: {
                pgnTokens: Object.fromEntries(games.map(({ game, tokens }) => [game.pgn, tokens])),
            },
            move_games: { result: { changed: false, start: 0, order: [] } },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, file.name);
    const list = page.getByRole("list", {
        name: repertoire ? "Chapters" : "Games",
        exact: true,
    });
    const second = list.locator('[data-line-index="1"] [role="button"]');
    if (repertoire) await expectLineTitle(second, "White 2", "Black 2");
    else await expect(second).toHaveText(/White 2 - Black 2/);
    return list;
}

const lineMoves = (page: Page) =>
    page.evaluate(() =>
        window.__E2E_TAURI__.invocations().filter(({ command }) => command === "move_games"),
    );

async function startLineDrag(page: Page, row: Locator) {
    const box = (await row.boundingBox())!;
    await page.mouse.move(box.x + 45, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 55, box.y + box.height / 2, { steps: 3 });
    await expect(page.locator("[data-line-drag-preview]")).toBeVisible();
    return box;
}

test("files-preview: repertoire clicks below the threshold select and double clicks open", async ({
    page,
    mockScenario,
    capture,
}) => {
    await page.setViewportSize({ width: 1920, height: 1100 });
    // The line gains moves below; this layout check writes nothing back to the mock collection.
    await page.addInitScript(() => localStorage.setItem("auto-save", "false"));
    const list = await openDragFile(page, mockScenario);
    const second = list.locator('[data-line-index="1"] [role="button"]');
    const box = (await second.boundingBox())!;
    await page.mouse.move(box.x + 45, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 47, box.y + box.height / 2 + 1);
    await expect(page.locator("[data-line-drag-preview]")).toHaveCount(0);
    await page.mouse.up();
    await expect(second).toHaveAttribute("aria-current", "true");
    expect(await lineMoves(page)).toEqual([]);
    await second.dblclick();
    await expect(page).toHaveURL(/\/$/);
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({ gameNumber: 1 });
    // The line's name and idea form one title above the board, with no player bar below it.
    const bars = page.locator("[data-board-bar]");
    await expect(bars).toHaveCount(1);
    await expect(bars).toHaveAttribute("data-board-bar", "above");
    await expect(bars).toHaveText("White 2Black 2");
    await capture("repertoire-board-title");
    // Height-bound, the board takes the room a bottom bar would have used.
    await page.setViewportSize({ width: 2560, height: 900 });
    await waitForFontsSettled(page);
    const space = await page.locator("[data-board-surface]").evaluate((surface) => {
        const card = surface.closest(".mantine-Paper-root")!.getBoundingClientRect();
        const board = surface.querySelector("cg-board")!.getBoundingClientRect();
        return card.bottom - board.bottom;
    });
    // Only the card's border and padding remain; a reserved bottom bar would leave about 38px.
    expect(space).toBeGreaterThanOrEqual(0);
    expect(space).toBeLessThan(8);
    // Unequal material sits in the one bar, beside the title and inside the bar.
    const board = page.locator("cg-board").first();
    // Material follows the title, so a capture never moves the board buttons on the right.
    const more = page
        .locator('[data-board-bar="above"]')
        .getByRole("button", { name: "More actions", exact: true });
    const buttonX = (await more.boundingBox())!.x;
    for (const [from, to] of [
        ["e2", "e4"],
        ["c7", "c5"],
        ["d2", "d4"],
        ["c5", "d4"],
    ])
        await playBoardMove(page, board, from, to);
    const bar = page.locator('[data-board-bar="above"]');
    await expect(bar.locator('[data-material-side="black"]')).toHaveText("+1");
    await expect(bar.locator('[data-material-piece="black-pawn"]')).toHaveCount(1);
    await expect(bar.locator('[data-material-side="white"]')).toHaveCount(0);
    expect((await more.boundingBox())!.x).toBe(buttonX);
    const layout = await bar.evaluate((element) => {
        const box = (node: Element) => node.getBoundingClientRect();
        // The name and idea on the bar's left; material follows them in the same group.
        const material = element.querySelector("[data-material]")!.parentElement!;
        const title = box(material.previousElementSibling!);
        return {
            bar: box(element).toJSON(),
            title: title.toJSON(),
            material: Array.from(
                element.querySelectorAll("[data-material-piece], [data-material-side] p"),
            ).map((node) => box(node).toJSON()),
        };
    });
    for (const item of layout.material) {
        expect(item.top).toBeGreaterThanOrEqual(layout.bar.top - 0.5);
        expect(item.bottom).toBeLessThanOrEqual(layout.bar.bottom + 0.5);
        expect(item.left).toBeGreaterThan(layout.title.right);
        expect(item.right).toBeLessThanOrEqual(layout.bar.right + 0.5);
        expect(item.width).toBeGreaterThan(0);
        expect(item.height).toBeGreaterThan(0);
    }
    await capture("repertoire-material-bar");
});

for (const belowHeading of [false, true]) {
    test(`files-preview: line drops ${belowHeading ? "below" : "above"} a heading`, async ({
        page,
        mockScenario,
        capture,
    }) => {
        await page.setViewportSize({ width: 1920, height: 1100 });
        if (belowHeading) {
            await page.emulateMedia({ reducedMotion: "reduce" });
            await page.addInitScript(() => localStorage.setItem("mantine-color-scheme", "dark"));
        }
        const list = await openDragFile(page, mockScenario);
        const indexCell = list
            .locator('[data-line-index="1"] [role="button"] > .mantine-Text-root')
            .first();
        await expect(indexCell).toHaveText("2");
        const indexStyle = await indexCell.evaluate((element) => {
            const opacities: string[] = [];
            for (let node: Element | null = element; node; node = node.parentElement) {
                opacities.push(getComputedStyle(node).opacity);
            }
            return { opacities };
        });
        expect(indexStyle.opacities, "game-list index opacity chain").toEqual(
            indexStyle.opacities.map(() => "1"),
        );
        const indexPaint = await paintedText(indexCell);
        expect(
            contrastRatio(indexPaint.color, indexPaint.layers),
            `game-list index contrast (${belowHeading ? "dark" : "light"})`,
        ).toBeGreaterThanOrEqual(4.5);
        // A drag copies the whole line, the row control together with its actions.
        const source = list.locator('[data-line-index="1"] [data-line-part="line"]');
        const heading = list.locator('[data-line-index="3"] [data-line-part="section"]');
        await expect(heading).toBeInViewport({ ratio: 1 });
        const box = await startLineDrag(page, source);
        const preview = page.locator("[data-line-drag-preview]");
        const previewBox = (await preview.boundingBox())!;
        expect(previewBox.width).toBeCloseTo(box.width, 0);
        expect(previewBox.height).toBeCloseTo(box.height, 0);
        const target = (await (
            belowHeading ? list.locator('[data-line-index="3"] [data-line-part="line"]') : heading
        ).boundingBox())!;
        await page.mouse.move(target.x + 60, target.y + 3, { steps: 5 });
        const marker = page.locator("[data-line-drop-marker]");
        await expect(marker).toBeVisible();
        await expect(marker).toHaveAttribute("data-before", "3");
        await expect(marker).toHaveAttribute("data-below-heading", String(belowHeading));
        expect((await marker.boundingBox())!.y + 1).toBeCloseTo(target.y, 0);
        expect(
            await marker.evaluate((element) => {
                const probe = document.createElement("span");
                probe.style.color = "var(--cf-primary)";
                element.append(probe);
                const matches =
                    getComputedStyle(element).backgroundColor === getComputedStyle(probe).color;
                probe.remove();
                return matches;
            }),
        ).toBe(true);
        await capture(`line-drop-${belowHeading ? "below" : "above"}`);
        await page.mouse.up();
        await expect.poll(() => lineMoves(page)).toHaveLength(1);
        expect((await lineMoves(page))[0].args).toEqual({
            file: repertoireFile.handle,
            gameMove: { kind: "line", source: 1, before: 3, belowHeading },
            revision: "drag-revision",
        });
        await expectLineTitle(list.locator('[aria-current="true"]'), "White 1", "Black 1");
        await expect(preview).toHaveCount(0);
        await expect(marker).toHaveCount(0);
    });
}

test("files-preview: a section moves by its heading only to a section boundary", async ({
    page,
    mockScenario,
    capture,
}) => {
    await page.setViewportSize({ width: 1920, height: 1100 });
    const list = await openDragFile(page, mockScenario);
    const heading = list.locator('[data-line-index="3"] [data-line-part="section"]');
    await expect(heading).toBeInViewport({ ratio: 1 });
    const source = (await heading.boundingBox())!;
    await page.mouse.move(source.x + 45, source.y + source.height / 2);
    await page.mouse.down();
    const middle = (await list.locator('[data-line-index="1"] [role="button"]').boundingBox())!;
    await page.mouse.move(middle.x + 60, middle.y + 5, { steps: 5 });
    const preview = page.locator("[data-line-drag-preview]");
    await expect(preview).toHaveText("Second section");
    const row = (await list.locator('[data-line-index="3"] [role="button"]').boundingBox())!;
    expect((await preview.boundingBox())!.height).toBe(row.height);
    await expect(page.locator("[data-line-drop-marker]")).toBeHidden();
    const target = (await list
        .locator('[data-line-index="0"] [data-line-part="section"]')
        .boundingBox())!;
    await page.mouse.move(target.x + 60, target.y + 3, { steps: 5 });
    await expect(page.locator("[data-line-drop-marker]")).toHaveAttribute("data-before", "0");
    await capture("section-drop");
    await page.mouse.up();
    await expect.poll(() => lineMoves(page)).toHaveLength(1);
    expect((await lineMoves(page))[0].args).toMatchObject({
        gameMove: { kind: "section", source: 3, before: 0, belowHeading: false },
        revision: "drag-revision",
    });
});

test("files-preview: stationary edge scrolling keeps a drag after its source unmounts", async ({
    page,
    mockScenario,
    capture,
}) => {
    const list = await openDragFile(page, mockScenario);
    const viewport = page.locator(".mantine-ScrollArea-viewport").filter({ has: list });
    await expect(viewport).toHaveCount(1);
    const dimensions = await viewport.evaluate((element) => ({
        height: element.clientHeight,
        scrollHeight: element.scrollHeight,
    }));
    expect(dimensions.height).toBeGreaterThan(0);
    expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.height + 300);
    const source = list.locator('[data-line-index="0"] [role="button"]');
    await startLineDrag(page, source);
    const bounds = (await viewport.boundingBox())!;
    await page.mouse.move(bounds.x + 60, bounds.y + bounds.height - 4);
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
    const marker = page.locator("[data-line-drop-marker]");
    await expect(marker).toBeVisible();
    const firstDestination = Number(await marker.getAttribute("data-before"));
    const firstTop = await viewport.evaluate((element) => element.scrollTop);
    await expect
        .poll(() => viewport.evaluate((element) => element.scrollTop))
        .toBeGreaterThan(firstTop + 100);
    await expect
        .poll(async () => Number(await marker.getAttribute("data-before")))
        .toBeGreaterThan(firstDestination);
    await expect(source).toHaveCount(0);
    await expect(page.locator("[data-line-drag-preview]")).toBeVisible();
    await expect(marker).toBeVisible();
    const before = Number(await marker.getAttribute("data-before"));
    expect(before).toBeGreaterThan(3);
    await page.mouse.move(bounds.x + 60, bounds.y + bounds.height / 2);
    await expect(marker).toBeVisible();
    const destination = Number(await marker.getAttribute("data-before"));
    await capture("stationary-edge-scroll");
    await page.mouse.up();
    await expect.poll(() => lineMoves(page)).toHaveLength(1);
    expect((await lineMoves(page))[0].args).toMatchObject({
        gameMove: { kind: "line", source: 0, before: destination, belowHeading: false },
    });
});

test("files-preview: Escape cancels a drag and section buttons never start one", async ({
    page,
    mockScenario,
}) => {
    const list = await openDragFile(page, mockScenario);
    const line = list.locator('[data-line-index="1"] [data-line-part="line"]');
    const row = line.locator('[role="button"]');
    const button = line.getByRole("button", { name: "Start section here", exact: true });
    await line.hover();
    const icon = (await button.locator("svg").boundingBox())!;
    await page.mouse.move(icon.x + icon.width / 2, icon.y + icon.height / 2);
    await page.mouse.down();
    await page.mouse.move(icon.x - 60, icon.y, { steps: 5 });
    await expect(page.locator("[data-line-drag-preview]")).toHaveCount(0);
    await page.mouse.up();
    await startLineDrag(page, line);
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-line-drag-preview]")).toHaveCount(0);
    await expect(page.locator("[data-line-drop-marker]")).toHaveCount(0);
    await page.mouse.up();
    expect(await lineMoves(page)).toEqual([]);
    await row.click();
    await expect(row).toHaveAttribute("aria-current", "true");
});

test("files-preview: other file types keep their row gestures", async ({ page, mockScenario }) => {
    const list = await openDragFile(page, mockScenario, false);
    const second = list.locator('[data-line-index="1"] [role="button"]');
    const box = (await second.boundingBox())!;
    await page.mouse.move(box.x + 45, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 65, box.y + box.height / 2);
    // The line can be dragged to a database, but nothing in this list is a place to drop it.
    await expect(page.locator("[data-line-drag-preview]")).toBeVisible();
    await expect(page.locator("[data-line-drop-marker]")).toHaveCount(0);
    await page.mouse.up();
    await expect(page.locator("[data-line-drag-preview]")).toHaveCount(0);
    expect(await lineMoves(page)).toEqual([]);
    // The wheel opens the game, and in the tree the file, behind the Library.
    const tabs = page.locator("button[data-tab-id]");
    const before = await tabs.count();
    await second.click({ button: "middle" });
    await expect(tabs).toHaveCount(before + 1);
    await page
        .getByRole("tree")
        .getByRole("treeitem", { selected: true })
        .click({ button: "middle" });
    await expect(tabs).toHaveCount(before + 2);
    await expect(page).toHaveURL(/\/library$/);
    await second.click();
    await expect(second).toHaveAttribute("aria-current", "true");
    await second.dblclick();
    await expect(page).toHaveURL(/\/$/);
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({ gameNumber: 1 });
});

async function openSectionedFile(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    delay: number,
) {
    const file = { ...repertoireFile, gameCount: 40 };
    const games = Array.from({ length: file.gameCount }, (_, index) => ({
        pgn: `[White "White ${index + 1}"]\n[Black "Black ${index + 1}"]\n[Section "Section ${index + 1}"]\n\n1. e4 c5 *`,
        stamp: String(index + 1).padStart(64, "0"),
        revision: "remembered-file-revision",
        present: true,
    }));
    const tokens = Object.fromEntries(
        games.map((game, index) => [
            game.pgn,
            [
                ...["White", "Black", "Section"].map((tag) => ({
                    type: "Header",
                    value: { tag, value: `${tag} ${index + 1}` },
                })),
                { type: "San", value: "e4" },
                { type: "San", value: "c5" },
                { type: "Outcome", value: "*" },
            ],
        ]),
    );
    await mockScenario({
        commands: filesWorkspaceCommands([], {
            list_file_workspace: { result: { entries: [file], unread: [] } },
            read_games: { pgnGames: games },
            read_game: { pgnGames: games },
            file_revision: { result: "remembered-file-revision" },
            lex_pgn: { pgnTokens: tokens, delay },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, file.name);
    const list = page.getByRole("list", { name: "Games", exact: true });
    const viewport = page.locator(".mantine-ScrollArea-viewport").filter({ has: list });
    const late = list.getByRole("button", { name: /White 40 - Black 40/ });
    return { file, list, viewport, late };
}

test("files-preview: returning to Library restores a late game after section headings load", async ({
    page,
    mockScenario,
}) => {
    const { file, viewport, late } = await openSectionedFile(page, mockScenario, 80);
    // Reach the last game through user scrolling before opening it.
    await expect(async () => {
        await viewport.hover();
        await page.mouse.wheel(0, 3000);
        await expect(late).toHaveAttribute("aria-description", "Section 40");
        // The list ends on a fraction of a pixel, so its last row may lack a sliver.
        await expect(late).toBeInViewport({ ratio: 0.98 });
    }).toPass();
    await expectCellStaysInViewport(late);
    await late.dblclick();
    await expect(page).toHaveURL(/\/$/);
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({ gameNumber: 39 });
    await page.locator("nav").getByRole("link", { name: "Library", exact: true }).click();
    await expect(page.getByRole("treeitem", { name: file.name, exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(late).toHaveAttribute("aria-current", "true");
    await expect(late).toHaveAttribute("aria-description", "Section 40");
    await expectCellStaysInViewport(late);
});

test("files-preview: a late game stays in place when headings above it load", async ({
    page,
    mockScenario,
}) => {
    const { list, viewport, late } = await openSectionedFile(page, mockScenario, 1000);
    // End the reveal without a real wheel traversing and loading the middle rows.
    await viewport.dispatchEvent("wheel");
    await expect(async () => {
        await viewport.evaluate((element) => {
            element.scrollTop = element.scrollHeight;
        });
        await expect(late).toHaveAttribute("aria-description", "Section 40");
        // The list ends on a fraction of a pixel, so its last row may lack a sliver.
        await expect(late).toBeInViewport({ ratio: 0.98 });
    }).toPass();
    await expectCellStaysInViewport(late);
    const readRanges = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "read_games")
                .map(({ args }) => ({ start: Number(args.start), end: Number(args.end) })),
        );
    const readsBefore = await readRanges();
    const middleIndex = 15;
    const includesMiddle = ({ start, end }: { start: number; end: number }) =>
        start <= middleIndex && end >= middleIndex;
    expect(readsBefore.some(includesMiddle)).toBe(false);
    // Read the late row's offset, the list's height and its scroll offset together, so a page cannot
    // commit between them. When headings arrive, the anchor's correction moves the offset and the
    // virtualizer renders earlier rows from its old offset until its scroll handler runs, all before
    // the next frame is painted. A read in between finds the late row unmounted, so read in the next
    // animation frame, the state that is painted. `top` is null if the row is not rendered there,
    // so the displacement check below still runs after a jump that unmounts it.
    //
    // With `seek`, first step towards the middle row, which lies in the gap between the loaded ends
    // (its offset is not known: a loaded row with a heading is taller than one still to load), until
    // the list reads it, then return to the end. All of it runs in the page: its headings arrive a
    // fixed delay after that read, and round trips to the test under load can outlast that delay,
    // which left nothing to arrive after the baseline was taken.
    const geometry = (seek = false) =>
        list.evaluate(
            async (listElement, { seek, middle, readsBefore, seekTimeoutMs }) => {
                const viewport = listElement.closest(".mantine-ScrollArea-viewport")!;
                const frame = () =>
                    new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                const middleRead = () =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter(({ command }) => command === "read_games")
                        .slice(readsBefore)
                        .some(
                            ({ args }) =>
                                Number(args.start) <= middle && Number(args.end) >= middle,
                        );
                if (seek) {
                    const deadline = performance.now() + seekTimeoutMs;
                    while (!middleRead()) {
                        if (performance.now() > deadline) {
                            throw new Error("the list never read the middle row");
                        }
                        const shown = [...listElement.querySelectorAll("[data-line-index]")].map(
                            (row) => Number(row.getAttribute("data-line-index")),
                        );
                        const step = viewport.clientHeight / 2;
                        if (Math.max(...shown) < middle) viewport.scrollTop += step;
                        else if (Math.min(...shown) > middle) viewport.scrollTop -= step;
                        // Step only once the list has rendered the last step: a step ahead of the
                        // render overshoots, and every page passed on the way queues its reads.
                        await frame();
                        await frame();
                    }
                    viewport.scrollTop = viewport.scrollHeight;
                    await frame();
                    await frame();
                }
                await frame();
                const row = listElement.querySelector('[data-line-index="39"] [role="button"]');
                return {
                    top:
                        row === null
                            ? null
                            : row.getBoundingClientRect().top -
                              viewport.getBoundingClientRect().top,
                    height: listElement.getBoundingClientRect().height,
                    scrollTop: viewport.scrollTop,
                };
            },
            {
                seek,
                middle: middleIndex,
                readsBefore: readsBefore.length,
                seekTimeoutMs: HEADING_QUEUE_TIMEOUT_MS,
            },
        );
    const before = await geometry(true);
    expect(before.top, "the late row is not rendered in a painted frame").not.toBeNull();
    await expect
        .poll(async () => (await geometry()).height, { timeout: HEADING_QUEUE_TIMEOUT_MS })
        .toBeGreaterThan(before.height);
    // No scrolling after the measurement: late headings must preserve the row's position.
    // Check the end-row displacement even if the virtualizer unmounts it after a jump.
    const after = await geometry();
    const growth = after.height - before.height;
    const correction = after.scrollTop - before.scrollTop;
    expect(
        Math.abs(growth - correction),
        "late row position moved when headings arrived",
    ).toBeLessThanOrEqual(1);
    expect(after.top, "the late row is not rendered in a painted frame").not.toBeNull();
    expect(Math.abs(after.top! - before.top!)).toBeLessThanOrEqual(1);
    await expectCellStaysInViewport(late);
});

for (const compact of [false, true]) {
    test(`files-preview: Trash view ${compact ? "320px at 200%" : "standard"}`, async ({
        page,
        mockScenario,
        assertNoHorizontalOverflow,
    }) => {
        await page.setViewportSize({ width: compact ? 320 : 1280, height: compact ? 3200 : 900 });
        await page.addInitScript(
            (scale) => localStorage.setItem("font-size", String(scale)),
            compact ? 200 : 100,
        );
        const item = "11111111-1111-4111-8111-111111111111";
        await mockScenario({
            commands: filesWorkspaceCommands([[]], {
                list_workspace_trash: {
                    result: {
                        items: [
                            {
                                item,
                                kind: "directory",
                                name: "Tournament preparation",
                                originalFolder: "Archive/Openings",
                                trashedSeconds: 1700000000,
                                category: null,
                            },
                            {
                                item: "22222222-2222-4222-8222-222222222222",
                                kind: null,
                                name: "Unreadable bucket",
                                originalFolder: "",
                                trashedSeconds: 1699900000,
                                category: "permission",
                            },
                        ],
                        olderCount: 3,
                        cursor: {
                            seconds: 1699900000,
                            item: "22222222-2222-4222-8222-222222222222",
                        },
                    },
                },
                restore_workspace_trash_item: { result: null },
                delete_workspace_trash_item: { result: null },
                empty_workspace_trash: { result: null },
            }),
        });
        await page.goto("/library");
        await expect(page.locator("html")).toHaveCSS("font-size", compact ? "32px" : "16px");
        await page.getByRole("button", { name: "Choose folder", exact: true }).click();
        const trash = page.getByRole("region", { name: "Trash", exact: true });
        await expect(trash.getByText("Archive/Openings", { exact: true })).toBeVisible();
        await expect(
            trash.getByRole("button", { name: "Restore", exact: true }).first(),
        ).toBeEnabled();
        await expect(
            trash.getByRole("button", { name: "Restore", exact: true }).last(),
        ).toBeDisabled();
        await assertNoHorizontalOverflow();
        await expect(page).toHaveScreenshot(`files-trash-${compact ? "compact" : "standard"}.png`, {
            fullPage: true,
        });
        await trash.getByRole("button", { name: "Restore", exact: true }).first().click();
        const dialog = page.getByRole("dialog", { name: "Restore file", exact: true });
        await dialog.getByRole("button", { name: "Restore", exact: true }).click();
        await expect(dialog).toHaveCount(0);
        const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
        expect(
            invocations.find(({ command }) => command === "restore_workspace_trash_item")?.args,
        ).toEqual({ workspace: filesWorkspaceFixture.workspace, item });
    });
}

const mandateComments = {
    Nf3: "62",
    Be3: "59. Olvidé mi preparación. Tengo Ld3 en mi prep.",
    Be2: "59",
};

function inlineCommentTokens(comments = mandateComments) {
    return [
        { type: "Header", value: { tag: "White", value: "Weiss" } },
        { type: "Header", value: { tag: "Black", value: "Schwarz" } },
        { type: "Header", value: { tag: "Result", value: "*" } },
        ..."d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e4 O-O Nf3 h6 Be3 Bd6 Be2"
            .split(" ")
            .flatMap((move) => [
                { type: "San", value: move },
                ...(move in comments
                    ? [{ type: "Comment", value: comments[move as keyof typeof comments] }]
                    : []),
            ]),
    ];
}

function tallCommentTokens(prefixMoves: string[] = []) {
    const longComment = Array.from(
        { length: 24 },
        (_, index) => `Preparation note ${index + 1}: develop the pieces and keep the king safe.`,
    ).join("\n\n");
    const tokens = inlineCommentTokens({
        ...mandateComments,
        Nf3: `${mandateComments.Nf3}\n\n${longComment}`,
        Be3: `${mandateComments.Be3}\n\n${longComment}`,
    });
    return [
        ...tokens.slice(0, 3),
        ...prefixMoves.map((move) => ({ type: "San", value: move })),
        ...tokens.slice(3),
    ];
}

async function expectCurrentNotationCellVisible(notation: Locator, move: string) {
    const currentCell = notation.locator('[data-notation-current="true"]');
    await expect(currentCell.getByRole("button", { name: move, exact: true })).toHaveCount(1);
    await expectCellStaysInViewport(currentCell);
}

async function expectCellStaysInViewport(cell: Locator) {
    // Measure in the next animation frame, the state that is painted. A virtualised row can be
    // unmounted and remounted for a few milliseconds before that frame (f-20261211-09), so a node
    // the locator resolved earlier may be detached by then; resolve it again rather than read a
    // node the user never sees as "outside".
    const measure = async () => {
        for (let attempt = 0; attempt < DETACHED_CELL_RETRIES; attempt += 1) {
            const placement = await cell.evaluate(async (cell) => {
                await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                const viewport = cell.isConnected
                    ? cell.closest(".mantine-ScrollArea-viewport")
                    : null;
                if (viewport === null) return { detached: true } as const;
                const bounds = cell.getBoundingClientRect();
                const top = viewport.getBoundingClientRect().top + viewport.clientTop;
                return {
                    detached: false,
                    inside: bounds.top >= top && bounds.bottom <= top + viewport.clientHeight,
                    cell: { top: bounds.top, bottom: bounds.bottom },
                    viewport: { top, bottom: top + viewport.clientHeight },
                } as const;
            });
            if (!placement.detached) return placement;
        }
        return { detached: true, inside: false } as const;
    };
    await expect.poll(async () => (await measure()).inside).toBe(true);
    // Let heading loads, layout updates and queued retries settle without scrolling.
    await cell.page().evaluate(async (settleFrames) => {
        for (let frame = 0; frame < settleFrames; frame += 1) {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
    }, SCROLL_SETTLE_FRAMES);
    const placement = await measure();
    expect(placement.inside, `the cell left its viewport: ${JSON.stringify(placement)}`).toBe(true);
}

for (const gesture of ["button", "double-click", "Enter"] as const) {
    test(`files-preview: non-first game ${gesture} opens its content and file index`, async ({
        page,
        mockScenario,
        capture,
    }) => {
        await mockScenario({
            commands: filesWorkspaceCommands([[gameOpeningFixture.file]], gameOpeningCommands),
        });
        await page.goto("/library");
        await page.getByRole("button", { name: "Choose folder", exact: true }).click();
        await selectFilesTreeRow(page, gameOpeningFixture.file.name);
        const second = page
            .getByRole("list", { name: "Games", exact: true })
            .getByRole("button", { name: /Second White - Second Black/ });
        const first = page
            .getByRole("list", { name: "Games", exact: true })
            .getByRole("button", { name: /First White - First Black/ });
        await expect(second).toBeVisible();
        const openGame = page.getByRole("button", { name: "Open game", exact: true });
        await expect(openGame).toHaveText("Open game");
        await expect(openGame).toBeEnabled();
        await capture("files-labelled-game");
        await expect(page).toHaveScreenshot("files-labelled-game.png", { fullPage: true });
        if (gesture === "button") {
            const before = await second.boundingBox();
            await second.click();
            await expect(second).toHaveAttribute("aria-current", "true");
            await expect(page).toHaveURL("/library");
            expect(await second.boundingBox()).toEqual(before);
            await openGame.click();
        } else if (gesture === "double-click") {
            await expect(first).toHaveAttribute("aria-current", "true");
            await second.dblclick();
        } else {
            await second.focus();
            await second.press("Enter");
        }
        await expect(page).toHaveURL(/\/$/);
        await expect(page.getByRole("tab", { name: /Second White - Second Black/ })).toBeVisible();
        expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({
            kind: "file",
            file: { handle: gameOpeningFixture.file.handle },
            gameNumber: 1,
        });
        await expect(page.getByRole("button", { name: "d4", exact: true })).toBeVisible();
    });
}

test("files-preview: a move key takes focus off the clicked row, Enter before it still opens", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[gameOpeningFixture.file]], gameOpeningCommands),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, gameOpeningFixture.file.name);
    const second = page
        .getByRole("list", { name: "Games", exact: true })
        .getByRole("button", { name: /Second White - Second Black/ });
    await second.click();
    await expect(second).toHaveAttribute("aria-current", "true");
    await expect(second).toBeFocused();
    const firstMove = page.getByRole("button", { name: "d4", exact: true });
    await expect(firstMove).toBeVisible();
    await expect(firstMove).not.toHaveAttribute("aria-current", "true");

    await page.keyboard.press("ArrowRight");

    await expect(firstMove).toHaveAttribute("aria-current", "true");
    await expect(second).not.toBeFocused();
    expect(await second.evaluate((row) => row.matches(":focus-visible"))).toBe(false);

    await second.click();
    await expect(second).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("tab", { name: /Second White - Second Black/ })).toBeVisible();
});

test("files-preview: a dragged row's preview keeps the row's real size and layout", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: filesWorkspaceCommands([[repertoireFile]], pgnFileCommands) });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    const row = page.getByRole("treeitem", { name: repertoireFile.name, exact: true });
    await expect(row).toBeVisible();

    // The name, not the row's centre, which can be one of its icon buttons.
    const name = (await row.getByText(repertoireFile.name, { exact: true }).boundingBox())!;
    const bounds = (await row.boundingBox())!;
    const columns = (element: Element) =>
        getComputedStyle(element.querySelector(":scope > div")!).gridTemplateColumns;
    const rowColumns = await row.evaluate(columns);
    const grab = { x: name.x + 4, y: name.y + name.height / 2 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 100, grab.y + 100, { steps: 4 });

    const preview = page.locator("body > [inert]");
    await expect(preview).toBeVisible();
    const rendered = (await preview.boundingBox())!;
    expect(rendered.width).toBeCloseTo(bounds.width, 0);
    expect(rendered.height).toBeCloseTo(bounds.height, 0);
    // Below and right of the pointer, so the row under it stays visible.
    expect(rendered.x).toBeCloseTo(grab.x + 100 + 12, 0);
    expect(rendered.y).toBeCloseTo(grab.y + 100 + 12, 0);
    await expect(preview).toHaveCSS("position", "fixed");
    expect(await preview.locator('[role="treeitem"]').evaluate(columns)).toBe(rowColumns);
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
});

test("files-preview: a repertoire line shows its section icon where it can be found", async ({
    page,
    mockScenario,
    capture,
    assertAccessible,
}) => {
    const file = { ...repertoireFile, metadata: { type: "repertoire" as const, tags: [] } };
    await mockScenario({ commands: filesWorkspaceCommands([[file]], pgnFileCommands) });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    await selectFilesTreeRow(page, file.name);
    const rows = page.locator('[data-line-part="line"]');
    const iconOf = (row: Locator) =>
        row.getByRole("button", { name: "Start section here", exact: true });
    await expect(iconOf(rows.nth(0))).toHaveCSS("opacity", "1");
    await expect(iconOf(rows.nth(1))).toHaveCSS("opacity", "0");
    // The section icons sit beside each row control, so no control nests another (nested-interactive).
    await assertAccessible();
    await capture("files-section-icon");

    await rows.nth(1).hover();
    await expect(iconOf(rows.nth(1))).toHaveCSS("opacity", "1");
    await iconOf(rows.nth(1)).click();
    const dialog = page.getByRole("dialog", { name: "Section", exact: true });
    await expect(dialog.getByRole("textbox", { name: "Name" })).toBeVisible();
    await capture("files-section-dialog");
    await expect(rows.nth(0).locator('[role="button"]')).toHaveAttribute("aria-current", "true");
    await expect(rows.nth(1).locator('[role="button"]')).not.toHaveAttribute("aria-current");
});

test("files-preview: a delete button that cannot delete stays hidden until its row is hovered, then dimmed", async ({
    page,
    mockScenario,
}) => {
    const file = {
        ...repertoireFile,
        gameCount: 2,
        metadata: { type: "game" as const, tags: [] },
    };
    const game = {
        pgn: '[White "White 1"]\n[Black "Black 1"]\n\n1. e4 c5 *',
        stamp: "1".repeat(64),
        revision: "delete-revision",
        present: true,
    };
    // Over the native read limit a game comes without text and stamp, so it cannot be deleted.
    const games = [game, { ...game, pgn: "", stamp: "", omission: "tooLarge" as const }];
    await mockScenario({
        commands: filesWorkspaceCommands([[file]], {
            ...pgnFileCommands,
            read_games: { pgnGames: games },
            read_game: { pgnGames: games },
            file_revision: { result: "delete-revision" },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, file.name);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    await page.locator(".mantine-Accordion-control").first().click();
    const second = page.locator('[data-line-index="1"]');
    const remove = second.locator("button:has(svg.lucide-trash-2)");
    await expect(remove).toBeDisabled();
    await expect(remove).toHaveCSS("opacity", "0");
    await second.hover();
    await expect(remove).toHaveCSS("opacity", "0.5");
});

for (const scheme of ["light", "dark", "dim"] as const) {
    test(`files-preview: the selected row's game count is readable with the pointer elsewhere in ${scheme}`, async ({
        page,
        mockScenario,
        capture,
        assertAccessible,
    }) => {
        await page.addInitScript((name) => {
            localStorage.setItem("mantine-color-scheme", name === "light" ? "light" : "dark");
            localStorage.setItem(
                "theme-variant",
                JSON.stringify(name === "dim" ? "dim" : "default"),
            );
        }, scheme);
        await mockScenario({
            commands: filesWorkspaceCommands([[repertoireFile]], pgnFileCommands),
        });
        await page.goto("/library");
        await page.getByRole("button", { name: /choose folder/i }).click();
        const row = await selectFilesTreeRow(page, repertoireFile.name);
        const html = page.locator("html");
        await expect(html).toHaveAttribute(
            "data-mantine-color-scheme",
            scheme === "light" ? "light" : "dark",
        );
        if (scheme === "dim") await expect(html).toHaveAttribute("data-cf-theme-variant", "dim");
        // A hovered row already strengthens its secondary text, so the pointer must leave it first.
        await page.mouse.move(0, 0);
        await expect.poll(() => row.evaluate((element) => element.matches(":hover"))).toBe(false);
        const count = row.getByText(String(repertoireFile.gameCount), { exact: true });
        const paint = await paintedText(count);
        expect(contrastRatio(paint.color, paint.layers)).toBeGreaterThanOrEqual(4.5);
        await assertAccessible();
        await capture(`files-selected-count-${scheme}`);
    });
}

test("files-preview: a section's icon opens its choices inside the window", async ({
    page,
    mockScenario,
}) => {
    const file = { ...repertoireFile, metadata: { type: "repertoire" as const, tags: [] } };
    const tokens = [
        { type: "Header", value: { tag: "Section", value: "mit g3" } },
        ...(pgnFileCommands.lex_pgn.result as unknown[]),
    ];
    await mockScenario({
        commands: filesWorkspaceCommands([[file]], {
            ...pgnFileCommands,
            lex_pgn: { result: tokens },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    await selectFilesTreeRow(page, file.name);
    await expect(page.getByText("mit g3").first()).toBeVisible();
    await page
        .locator('[data-line-part="line"]')
        .first()
        .getByRole("button", { name: "Section", exact: true })
        .click();
    for (const name of ["Rename section", "Remove section"]) {
        await expect(page.getByRole("menuitem", { name, exact: true })).toBeInViewport({
            ratio: 1,
        });
    }
    // The choice replaces the menu with its dialog, so the item click must not end the editor.
    await page.getByRole("menuitem", { name: "Rename section", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Section", exact: true });
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("mit g3");
});

test("files-preview: a chapter is renamed from its right-click menu", async ({
    page,
    mockScenario,
    capture,
    assertAccessible,
}) => {
    const file = { ...repertoireFile, metadata: { type: "repertoire" as const, tags: [] } };
    // The list read the chapter at this identity, and the write answers with the same one.
    const { stamp, revision } = pgnFileCommands.read_game.result as {
        stamp: string;
        revision: string;
    };
    await mockScenario({
        commands: filesWorkspaceCommands([[file]], {
            ...pgnFileCommands,
            set_game_names: { result: { stamp, revision } },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    await selectFilesTreeRow(page, file.name);
    const row = page.locator('[data-line-part="line"]').first();
    await expect(row).toContainText("Weiss");
    await row.click({ button: "right" });
    const rename = page.getByRole("menuitem", { name: "Rename chapter", exact: true });
    await expect(rename).toBeInViewport({ ratio: 1 });
    await expect(
        page.getByRole("menuitem", { name: "Start section here", exact: true }),
    ).toBeVisible();
    // No axe check while a Mantine menu is open: its dropdown always holds a focus div[tabindex]
    // that axe's aria-required-children rejects.
    await capture("files-chapter-menu");

    await rename.click();
    const dialog = page.getByRole("dialog", { name: "Rename chapter", exact: true });
    const name = dialog.getByRole("textbox", { name: "Chapter name" });
    await expect(name).toHaveValue("Weiss");
    await expect(dialog.getByRole("textbox", { name: "Idea" })).toHaveValue("Schwarz");
    await assertAccessible();
    await capture("files-chapter-rename");

    await name.fill("Holländisch mit g3");
    await dialog.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const writes = await page.evaluate(() =>
        window.__E2E_TAURI__.invocations().filter(({ command }) => command === "set_game_names"),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.args).toMatchObject({
        n: 0,
        names: { white: "Holländisch mit g3", black: null, event: null },
        stamp,
        revision,
    });
});

test("files-preview: the card fills the window and shows the whole board and its controls", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
    capture,
}) => {
    // A ChessBase evaluation profile ahead of the first move: machine data, never comment prose.
    const lexPgn = pgnFileCommands.lex_pgn.result as unknown[];
    const firstMove = lexPgn.findIndex((token) => (token as { type: string }).type === "San");
    const withCommand = [
        ...lexPgn.slice(0, firstMove),
        { type: "Comment", value: "[%evp 0,34,61,53] sofort vertreiben" },
        ...lexPgn.slice(firstMove),
    ];
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoireFile]], {
            ...pgnFileCommands,
            lex_pgn: { result: withCommand },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    await expect(page.getByText("Weiss - Schwarz").first()).toBeVisible();
    await expect
        .poll(() => page.getByText("Weiss - Schwarz").count())
        .toBeGreaterThanOrEqual(MIN_VISIBLE_GAME_ROWS);
    await expect(page.getByText("sofort vertreiben")).toBeVisible();
    await expect(page.getByText(/%evp/)).toHaveCount(0);

    const listViewport = page
        .locator(".mantine-ScrollArea-viewport")
        .filter({ has: page.getByText("Weiss - Schwarz").first() });
    const listHeight = await listViewport.evaluate((element) => element.clientHeight);
    expect(listHeight).toBeGreaterThanOrEqual(MIN_VISIBLE_GAME_ROWS * GAME_ROW_HEIGHT_PX);

    const board = page.locator(".cg-wrap");
    await expect(board).toBeInViewport({ ratio: 1 });
    const boardBox = await board.boundingBox();
    expect(boardBox).not.toBeNull();
    expect(Math.abs(boardBox!.width - boardBox!.height)).toBeLessThanOrEqual(1);
    // The board's own box can be square while an ancestor with `overflow: hidden` cuts it off.
    const clippedBy = await board.evaluate((element) => {
        const bottom = element.getBoundingClientRect().bottom;
        for (let node = element.parentElement; node; node = node.parentElement) {
            if (getComputedStyle(node).overflow === "visible") continue;
            if (node.getBoundingClientRect().bottom + 1 < bottom) return node.className;
        }
        return null;
    });
    expect(clippedBy).toBeNull();

    for (const name of ["Go to start", "Previous move", "Next move", "Go to end"]) {
        await expect(page.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    }

    await assertNoHorizontalOverflow();
    await capture("files-preview");
    await expect(page).toHaveScreenshot("files-preview.png");
});

test("files-preview: a failed move is explained beside its button with 20 folders", async ({
    page,
    mockScenario,
    capture,
}) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const folders = Array.from({ length: 20 }, (_, index) => ({
        ...filesWorkspaceFixture.openingDirectory,
        handle: { id: { id: `folder-${index}` }, kind: "fileWorkspace" },
        name: `Folder ${index + 1}`,
    }));
    const listing = [...folders, repertoireFile];
    await mockScenario({
        commands: filesWorkspaceCommands([listing, listing], {
            ...pgnFileCommands,
            move_workspace_entry: {
                error: { tag: "backend-error", category: "conflict", message: "name exists" },
            },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    await page
        .getByRole("treeitem", { name: repertoireFile.name, exact: true })
        .getByRole("button", { name: "Move", exact: true })
        .click();
    const dialog = page.getByRole("dialog", { name: "Move file", exact: true });
    await dialog.getByRole("radio", { name: "Folder 1", exact: true }).check();
    const move = dialog.getByRole("button", { name: "Move", exact: true });
    await move.click();
    await expect(dialog.getByRole("alert")).toBeInViewport({ ratio: 1 });
    await expect(move).toBeInViewport({ ratio: 1 });
    const alertBox = (await dialog.getByRole("alert").boundingBox())!;
    expect(alertBox.y + alertBox.height).toBeLessThanOrEqual((await move.boundingBox())!.y);
    await capture("move-failed-20-folders");
});

test("files-preview: Export to PGN saves the file under its name where the user picks", async ({
    page,
    mockScenario,
}) => {
    const repertoire = {
        ...filesWorkspaceFixture.pgnFile,
        name: "Sicilian",
        metadata: { type: "repertoire", tags: [] },
    };
    const exportGrant = {
        handle: { id: { id: "export-grant" }, kind: "fileWorkspace" },
        displayName: "Sicilian.pgn",
        availability: "available",
    };
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoire]], {
            ...pgnFileCommands,
            issue_pgn_export_destination: { result: exportGrant },
            export_pgn_file: { result: null },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    await selectFilesTreeRow(page, repertoire.name);
    const menu = await openLibraryDetailMenu(page);
    await waitForFontsSettled(page);
    await expect(menu).toHaveScreenshot("files-detail-menu.png");
    await menu.getByRole("menuitem", { name: "Export to PGN", exact: true }).click();
    const calls = (command: string) =>
        page.evaluate(
            (wanted) =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter((call) => call.command === wanted)
                    .map((call) => call.args),
            command,
        );
    await expect
        .poll(() => calls("export_pgn_file"))
        .toEqual([{ file: repertoire.handle, destination: exportGrant.handle }]);
    expect(await calls("issue_pgn_export_destination")).toEqual([{ suggestedName: "Sicilian" }]);
    const again = await openLibraryDetailMenu(page);
    await expect(again.getByRole("menuitem", { name: "Export to PGN", exact: true })).toBeEnabled();
});

test("files-preview: a right click on the board offers flip, copy PGN and copy FEN", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
    capture,
}) => {
    await mockScenario({ commands: filesWorkspaceCommands([[repertoireFile]], pgnFileCommands) });
    await page.goto("/library");
    const copiedTexts = await recordClipboardWrites(page);
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    const board = page.locator("cg-board");
    await expect(board).toBeVisible();
    const flip = page.getByRole("menuitem", { name: "Flip board", exact: true });
    const copy = page.getByRole("menuitem", { name: "Copy FEN", exact: true });
    const boardBox = (await board.boundingBox())!;
    const orientation = page.locator(".cg-wrap");
    const menu = page.getByRole("menu");
    const menuLeft = async () => Math.round((await menu.boundingBox())?.x ?? -1);

    await board.click({ button: "right" });
    await expect(flip).toBeInViewport({ ratio: 1 });
    await expect(copy).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("menuitem", { name: /^Copy PGN/ })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("menuitem")).toHaveCount(3);
    await assertNoHorizontalOverflow();
    await capture("files-preview-board-menu");
    await expect.poll(menuLeft).toBeGreaterThan(0);
    const centreLeft = await menuLeft();

    await page.getByRole("heading", { name: "Library", exact: true }).click();
    await expect(flip).toHaveCount(0);

    // Opens where the pointer is, also close to the window's lower edge.
    // By coordinates: Chessground's shape layer covers the corner, and a real click bubbles past it.
    await page.mouse.click(boardBox.x + boardBox.width - 4, boardBox.y + boardBox.height - 4, {
        button: "right",
    });
    await expect(flip).toBeInViewport({ ratio: 1 });
    await expect(copy).toBeInViewport({ ratio: 1 });
    await expect.poll(menuLeft).toBeGreaterThan(centreLeft);

    // A right click elsewhere moves the open menu there.
    await board.click({ button: "right" });
    await expect.poll(menuLeft).toBe(centreLeft);

    await expect(orientation).toHaveClass(/orientation-white/);
    await flip.click();
    await expect(flip).toHaveCount(0);
    await expect(orientation).toHaveClass(/orientation-black/);
    const orientationWrites = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "set_game_orientation"),
    );
    expect(orientationWrites).toHaveLength(1);
    expect(orientationWrites[0]?.args).toMatchObject({ n: 0, orientation: "black" });

    await board.click({ button: "right" });
    await copy.click();
    await expect(copy).toHaveCount(0);
    expect(await copiedTexts()).toEqual([
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    ]);
    await expect(page.locator("svg.cg-shapes g[cgHash] rect.cg-square-mark")).toHaveCount(0);
});

test("files-preview: variation chooser lies inside the preview board at its top edge", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoireFile]], {
            ...pgnFileCommands,
            lex_pgn: {
                result: [
                    { type: "Header", value: { tag: "White", value: "Weiss" } },
                    { type: "Header", value: { tag: "Black", value: "Schwarz" } },
                    { type: "San", value: "e4" },
                    { type: "ParenOpen" },
                    { type: "San", value: "d4" },
                    { type: "ParenClose" },
                    { type: "San", value: "c5" },
                ],
            },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    const board = page.locator("cg-board");
    await expect(board).toBeVisible();
    await page.getByRole("button", { name: "Next move", exact: true }).click();
    const chooser = page.getByRole("listbox", { name: "Choose a continuation" });
    await expect(chooser.getByRole("option")).toHaveText(["1. e4", "1. d4"]);
    await assertChooserInsideBoard(board, chooser);
    const accessibility = await new AxeBuilder({ page })
        .include('.mantine-Paper-root:has(> [role="listbox"])')
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
    expect(accessibility.violations).toEqual([]);
    await chooser.getByRole("option", { name: "1. d4", exact: true }).click();
    await expect(chooser).toBeHidden();
    // Chessground stores each rendered piece's square in cgKey, independent of orientation.
    await expect
        .poll(() => whitePawnSquares(board))
        .toEqual(["a2", "b2", "c2", "d4", "e2", "f2", "g2", "h2"]);
});

test("files-preview: saved shapes stay beside chooser arrows and follow the chosen node", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoireFile]], {
            ...pgnFileCommands,
            lex_pgn: {
                result: [
                    { type: "Header", value: { tag: "White", value: "Weiss" } },
                    { type: "Header", value: { tag: "Black", value: "Schwarz" } },
                    { type: "Comment", value: "[%cal Ra2a4] [%csl Ch5]" },
                    { type: "San", value: "e4" },
                    { type: "ParenOpen" },
                    { type: "San", value: "d4" },
                    { type: "Comment", value: "[%cal Of7f5]" },
                    { type: "ParenClose" },
                ],
            },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    const preview = page.locator(".cg-wrap");
    await expect(preview).toBeVisible();
    const svg = preview.locator("svg.cg-shapes");
    const savedArrow = svg.locator("g[cgHash*=',a2,a4,red'] line");
    const savedSquare = svg.locator("g[cgHash*=',h5,h5,cyan'] rect.cg-square-mark");
    await expect(savedArrow).toHaveAttribute("stroke", "#882020");
    await expect(savedSquare).toHaveAttribute("stroke", "#00bcd4");
    await expect(svg.locator("g[cgHash] line")).toHaveCount(1);
    await expect(svg.locator("g[cgHash] rect.cg-square-mark")).toHaveCount(1);

    await page.getByRole("button", { name: "Next move", exact: true }).click();
    const chooser = page.getByRole("listbox", { name: "Choose a continuation" });
    await expect(chooser.getByRole("option")).toHaveText(["1. e4", "1. d4"]);
    await expect(svg.locator("g[cgHash] line")).toHaveCount(3);
    await expect(svg.locator("g[cgHash] rect.cg-square-mark")).toHaveCount(1);
    await expect(savedArrow).toHaveAttribute("stroke", "#882020");
    await expect(savedSquare).toHaveAttribute("stroke", "#00bcd4");
    await expect(svg.locator("g[cgHash*=',e2,e4,continuationSelected'] line")).toHaveAttribute(
        "marker-end",
        /^url\(#cg\d+-arrowhead-cs\)$/,
    );
    await expect(svg.locator("g[cgHash*=',d2,d4,continuationOther'] line")).toHaveAttribute(
        "marker-end",
        /^url\(#cg\d+-arrowhead-co\)$/,
    );

    await chooser.getByRole("option", { name: "1. d4", exact: true }).click();
    await expect(chooser).toBeHidden();
    await expect(svg.locator("g[cgHash] line")).toHaveCount(1);
    await expect(svg.locator("g[cgHash] rect.cg-square-mark")).toHaveCount(0);
    await expect(svg.locator("g[cgHash*=',f7,f5,orange'] line")).toHaveAttribute(
        "stroke",
        "#ff6600",
    );
    await expect(page).toHaveURL("/library");
});

test("files-preview: the preview eye hides notation until Show moves reveals it", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 1920, height: 1100 });
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
    const e4 = page.getByRole("button", { name: "e4", exact: true });
    await expect(e4).toBeVisible();
    await page.getByRole("button", { name: "Hide moves", exact: true }).click();
    await expect(
        page.getByRole("button", { name: "Always show moves", exact: true }),
    ).toBeVisible();
    // Hidden moves are not rendered at all: a blurred move still showed an annotation's colour.
    await expect(page.locator("[data-notation-placeholder]")).toBeVisible();
    await expect(page.locator("[data-notation-rows]")).toHaveCount(0);
    await expect(e4).toHaveCount(0);
    await page.getByRole("button", { name: "Show moves", exact: true }).click();
    await expect(page.locator("[data-notation-placeholder]")).toHaveCount(0);
    await expect(e4).toBeVisible();
});

test("files-preview: numbered comment prose stays inline with its moves", async ({
    page,
    mockScenario,
}) => {
    // Wide enough for the first move pair and its comment on one line beside the board.
    await page.setViewportSize({ width: 1600, height: 900 });
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoireFile]], {
            ...pgnFileCommands,
            lex_pgn: { result: inlineCommentTokens() },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);

    const notation = page
        .locator(".mantine-ScrollArea-viewport")
        .filter({ has: page.getByRole("button", { name: "♘f3", exact: true }) });
    await expect(notation.getByText(mandateComments.Be3, { exact: true })).toBeVisible();
    await expect(notation.locator("ol, li")).toHaveCount(0);
    const nf3 = notation.getByRole("button", { name: "♘f3", exact: true });
    const h6 = notation.getByRole("button", { name: "h6", exact: true });
    await expect(nf3).toBeInViewport({ ratio: 1 });
    await expect(h6).toBeInViewport({ ratio: 1 });
    const nf3Box = (await nf3.boundingBox())!;
    const h6Box = (await h6.boundingBox())!;
    expect(nf3Box.y).toBe(h6Box.y);
    await expect(page).toHaveScreenshot("files-inline-comment-prose.png");
});

test("files-preview: navigation reveals both ends of a notation row taller than its viewport", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoireFile]], {
            ...pgnFileCommands,
            lex_pgn: {
                result: tallCommentTokens(),
            },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);

    const notation = page
        .locator(".mantine-ScrollArea-viewport")
        .filter({ has: page.getByRole("button", { name: "d4", exact: true }) });
    const tallRow = notation.locator("[data-index]").filter({
        has: page.getByRole("button", { name: "d4", exact: true }),
    });
    await expect(tallRow.getByRole("button", { name: "♗e2", exact: true })).toHaveCount(1);
    await expect
        .poll(async () => {
            const rowHeight = (await tallRow.boundingBox())?.height ?? 0;
            const viewportHeight = await notation.evaluate((element) => element.clientHeight);
            return rowHeight > viewportHeight && viewportHeight > 0;
        })
        .toBe(true);

    // Toolbar navigation must reveal the cell itself, without a move click scrolling it first.
    for (const move of ["d4", "♗e2", "d4"]) {
        if (move === "d4") {
            await page.getByRole("button", { name: "Go to start", exact: true }).click();
            await page.getByRole("button", { name: "Next move", exact: true }).click();
        } else {
            await page.getByRole("button", { name: "Go to end", exact: true }).click();
        }
        await expectCurrentNotationCellVisible(notation, move);
    }
});

test("files-preview: navigation mounts a distant tall row and reveals its selected cell", async ({
    page,
    mockScenario,
}) => {
    // Forty full rows leave the final commented row outside the viewport and its overscan.
    const earlierMoves = Array.from({ length: 320 }, () => ["Nf3", "Nf6", "Ng1", "Ng8"]).flat();
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoireFile]], {
            ...pgnFileCommands,
            lex_pgn: {
                result: tallCommentTokens(earlierMoves),
            },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);

    // Keep the viewport locator stable while virtual rows mount and unmount.
    const notation = page.locator(".mantine-ScrollArea-viewport").filter({
        has: page.locator("[data-index]"),
    });
    const tallRow = notation.locator('[data-index="40"]');
    await expect(tallRow).toHaveCount(0);
    await page.getByRole("button", { name: "Go to end", exact: true }).click();
    await expectCurrentNotationCellVisible(notation, "♗e2");
    expect((await tallRow.boundingBox())!.height).toBeGreaterThan(
        await notation.evaluate((element) => element.clientHeight),
    );

    // Returning to the first short row makes the tall row unmounted again.
    await page.getByRole("button", { name: "Go to start", exact: true }).click();
    await expect(tallRow).toHaveCount(0);
    // Separate events let the short selection commit, without actionability or visibility waits.
    await page
        .getByRole("button", { name: "Next move", exact: true })
        .evaluate((button: HTMLButtonElement) => button.click());
    await page
        .getByRole("button", { name: "Go to end", exact: true })
        .evaluate((button: HTMLButtonElement) => button.click());
    await expectCurrentNotationCellVisible(notation, "♗e2");

    // The fifteen-move final row starts at d4, fourteen plies before its end.
    await page.evaluate(() => {
        const previous = document.querySelector<HTMLButtonElement>(
            'button[aria-label="Previous move"]',
        )!;
        for (let index = 0; index < 14; index += 1) previous.click();
    });
    await expectCurrentNotationCellVisible(notation, "d4");
});
