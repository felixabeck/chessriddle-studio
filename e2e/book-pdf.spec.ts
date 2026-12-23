import { readFileSync } from "node:fs";
import type {
    BookInfo,
    BookMoves,
    BookPage,
    RegionReading,
    Token,
} from "../src/bindings/generated";
import en from "../src/translation/en-US.json" with { type: "json" };
import {
    activeWorkspaceTab,
    expect,
    test,
    waitForTransitionsSettled,
    whitePawnSquares,
    type MockScenario,
} from "./fixtures";
import { scoresheetPhotoCommands } from "./scoresheetPhotoImport";

const text = en.translation;

// The page from scripts/diagram-model/fixture_page.py: 700 × 990 px with one Merida diagram.
const PAGE_PICTURE = `data:image/jpeg;base64,${readFileSync(
    new URL("./book-page.jpg", import.meta.url),
).toString("base64")}`;
const PLACEMENT = "r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N2N2/PP2BPPP/R2QKB1R";
const DIAGRAM_AREA = { x0: 269, y0: 261, x1: 731, y1: 588 };

const info: BookInfo = {
    handle: { id: { id: "book-1" }, kind: "pdfBook" },
    title: "Isolated Queen's Pawn",
    pageRatios: [700 / 990, 700 / 990],
};

const page: BookPage = {
    picture: PAGE_PICTURE,
    diagrams: [{ area: DIAGRAM_AREA, placement: PLACEMENT, confidence: 0.98 }],
};

function scenario(regions: RegionReading[] = [], unsearchedPages = 0): MockScenario {
    return {
        commands: {
            book_open: { result: info },
            book_info: { result: info },
            book_render_page: { result: page },
            book_render_sharp_page: { result: PAGE_PICTURE },
            book_contents: {
                result: [
                    { level: 1, page: 1, title: "The isolated pawn" },
                    { level: 2, page: 2, title: "Blockade on d5" },
                ],
            },
            book_search: {
                result: {
                    hits: [
                        { page: 1, areas: [{ x0: 130, y0: 120, x1: 260, y1: 140 }] },
                        { page: 2, areas: [{ x0: 130, y0: 120, x1: 260, y1: 140 }] },
                    ],
                    more: false,
                    hasText: true,
                    unsearchedPages,
                },
            },
            book_recognize_region: { outcomes: regions.map((result) => ({ result })) },
        },
    };
}

async function openBook(page: import("@playwright/test").Page) {
    await page.goto("/");
    await page
        .getByRole("button", { name: text["Home.Card.OpenBook.Button"], exact: true })
        .click();
    await expect(
        page.getByRole("tab", { name: text["Board.Tabs.Book"], exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("img", { name: "Page 1", exact: true })).toBeVisible();
}

test("a book opened from the New Tab page shows beside the board, and its diagram opens there", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario());
    await openBook(page);
    const panel = page.getByTestId("book-panel");
    await expect(panel.getByTestId("book-page-number")).toHaveValue("1");
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("book-panel.png");

    await panel.getByRole("button", { name: text["Book.OpenDiagram"] }).first().click();
    const dialog = page.getByRole("dialog", { name: text["Book.Dialog.Title"] });
    await expect(dialog.getByTestId("book-diagram-choose-side")).toBeVisible();
    const analyse = dialog.getByTestId("book-diagram-analyse");
    await expect(analyse).toBeDisabled();
    // The disabled action says what is missing when the pointer rests on it.
    const spot = (await analyse.boundingBox())!;
    await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2);
    await expect(page.getByRole("tooltip")).toHaveText(text["Book.Dialog.ChooseSide"]);
    await expect(dialog).toHaveScreenshot("book-diagram-missing-side.png");
    await dialog
        .getByTestId("book-diagram-side")
        .getByText(text["Fen.White"], { exact: true })
        .click();
    await expect(analyse).toBeEnabled();
    await waitForTransitionsSettled(page);
    await expect(dialog).toHaveScreenshot("book-diagram-dialog.png");

    await analyse.click();
    await expect(dialog).toHaveCount(0);
    await expect
        .poll(() => whitePawnSquares(page.locator("#left cg-board")))
        .toEqual(["a2", "b2", "c4", "d4", "f2", "g2", "h2"]);
    // The book stays on the tab, at its page, beside the new game.
    expect((await activeWorkspaceTab(page))?.book).toEqual({
        handle: info.handle,
        page: 1,
        view: { fit: "page", zoom: 1 },
    });
    await expect(panel).toBeVisible();
});

test("one whole page at a time: the wheel turns pages, Ctrl with the wheel zooms, Fit width lists them", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario());
    await openBook(page);
    const panel = page.getByTestId("book-panel");
    const pages = panel.locator("[data-book-page]");
    const number = panel.getByTestId("book-page-number");
    await expect(pages).toHaveCount(1);
    const whole = (await pages.boundingBox())!;
    const room = (await panel.getByTestId("book-pages").boundingBox())!;
    expect(whole.y).toBeGreaterThanOrEqual(room.y);
    expect(whole.y + whole.height).toBeLessThanOrEqual(room.y + room.height);

    await page.mouse.move(room.x + room.width / 2, room.y + room.height / 2);
    await page.mouse.wheel(0, 120);
    await expect(number).toHaveValue("2");
    await expect(pages).toHaveAttribute("data-book-page", "2");

    const scale = await page.evaluate(() => window.devicePixelRatio);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");
    await expect
        .poll(async () => (await pages.boundingBox())!.width)
        .toBeGreaterThan(whole.width * 1.3);
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(scale);
    await waitForTransitionsSettled(page);
    await expect(panel).toHaveScreenshot("book-zoomed.png");

    await panel.getByRole("button", { name: text["Book.FitWidth"], exact: true }).click();
    await expect(pages).toHaveCount(2);
    await expect(number).toHaveValue("2");
    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await expect(panel).toHaveScreenshot("book-fit-width.png");
});

test("low pages in Fit width keep the page jumped to, load down to the last in view, and end at the last", async ({
    page,
    mockScenario,
}) => {
    // Strips, as the panel here is only about 300 px high: what double pages are in a tall one.
    const strips: BookInfo = { ...info, pageRatios: Array<number>(30).fill(10) };
    const base = scenario();
    await mockScenario({
        commands: {
            ...base.commands,
            book_open: { result: strips },
            book_info: { result: strips },
        },
    });
    await openBook(page);
    const panel = page.getByTestId("book-panel");
    const number = panel.getByTestId("book-page-number");
    const list = panel.getByTestId("book-pages");
    await panel.getByRole("button", { name: text["Book.FitWidth"], exact: true }).click();
    const zoomOut = panel.getByRole("button", { name: text["Book.ZoomOut"], exact: true });
    while (await zoomOut.isEnabled()) await zoomOut.click();
    await expect(list).toHaveAttribute("data-fit", "width");
    const storedPage = async () => (await activeWorkspaceTab(page))?.book?.page;

    // Two frames let the scroll event of the jump itself arrive.
    const settled = () =>
        page.evaluate(
            () =>
                new Promise<void>((resolve) =>
                    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
                ),
        );
    await number.fill("10");
    await settled();
    await expect(number).toHaveValue("10");
    await expect.poll(storedPage).toBe(10);
    await panel.getByRole("button", { name: text["Book.NextPage"], exact: true }).click();
    await settled();
    await expect(number).toHaveValue("11");
    await panel.getByRole("button", { name: text["Book.PreviousPage"], exact: true }).click();
    await settled();
    await expect(number).toHaveValue("10");

    // More pages are in view than are loaded around one page, and each has its picture.
    const inView = await list.evaluate((element) => {
        const room = element.getBoundingClientRect();
        return [...element.querySelectorAll<HTMLElement>("[data-book-page]")]
            .filter((each) => {
                const box = each.getBoundingClientRect();
                return box.bottom > room.top && box.top < room.bottom;
            })
            .map((each) => each.dataset.bookPage!);
    });
    expect(inView.length).toBeGreaterThan(4);
    for (const each of inView) {
        await expect(panel.getByRole("img", { name: `Page ${each}`, exact: true })).toBeVisible();
    }

    await number.fill("29");
    await settled();
    await expect(number).toHaveValue("29");
    await list.evaluate((element) => element.scrollTo(0, 0));
    await expect(number).not.toHaveValue("29");
    await list.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect(number).toHaveValue("30");
});

test("Zoom out keeps the corner of a large page in view", async ({ page, mockScenario }) => {
    await mockScenario(scenario());
    await openBook(page);
    const panel = page.getByTestId("book-panel");
    const view = panel.getByTestId("book-pages");
    const zoomIn = panel.getByRole("button", { name: text["Book.ZoomIn"], exact: true });
    while (await zoomIn.isEnabled()) await zoomIn.click();
    await view.evaluate((element) => element.scrollTo(element.scrollWidth, element.scrollHeight));
    const toCorner = () =>
        view.evaluate((element) => ({
            right: element.scrollWidth - element.clientWidth - element.scrollLeft,
            bottom: element.scrollHeight - element.clientHeight - element.scrollTop,
        }));
    await expect.poll(async () => (await toCorner()).bottom).toBeLessThan(2);
    const width = async () => (await panel.locator("[data-book-page]").boundingBox())!.width;
    const large = await width();
    await panel.getByRole("button", { name: text["Book.ZoomOut"], exact: true }).click();
    await expect.poll(width).toBeLessThan(large);
    const { right, bottom } = await toCorner();
    expect(right).toBeLessThan(2);
    expect(bottom).toBeLessThan(2);
});

test("a book of which some pages are pictures names them under the search field", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario([], 9));
    await openBook(page);
    const panel = page.getByTestId("book-panel");
    await panel.getByRole("button", { name: text["Book.Search.Open"], exact: true }).click();
    const field = panel.getByTestId("book-search-field");
    await field.fill("pawn");
    const notice = panel.getByTestId("book-search-unsearched");
    await expect(notice).toHaveText("9 pages hold no readable text and were not searched.");
    const [above, below] = [(await field.boundingBox())!, (await notice.boundingBox())!];
    expect(below.y).toBeGreaterThanOrEqual(above.y + above.height);
});

test("contents and search lead to a page, and the New Tab page lists the book where it was left", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario());
    await openBook(page);
    const panel = page.getByTestId("book-panel");
    const number = panel.getByTestId("book-page-number");
    await panel.getByRole("button", { name: text["Book.Contents.Title"], exact: true }).click();
    const contents = page.getByRole("dialog", { name: text["Book.Contents.Title"] });
    await expect(contents.getByRole("button")).toHaveCount(2);
    await waitForTransitionsSettled(page);
    await expect(contents).toHaveScreenshot("book-contents.png");
    await contents.getByRole("button", { name: /Blockade on d5/ }).click();
    await expect(number).toHaveValue("2");

    await panel.getByRole("button", { name: text["Book.Search.Open"], exact: true }).click();
    await panel.getByTestId("book-search-field").fill("pawn");
    await expect(panel.getByTestId("book-search-status")).toHaveText("2 of 2");
    await expect(panel.getByTestId("book-mark")).toHaveCount(1);
    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await expect(panel).toHaveScreenshot("book-search.png");
    await panel.getByTestId("book-search-field").press("Enter");
    await expect(number).toHaveValue("1");
    // Back to page 2: a book opened for the first time would start at page 1.
    await panel.getByTestId("book-search-field").press("Enter");
    await expect(number).toHaveValue("2");
    await panel.getByTestId("book-search-field").press("Escape");
    await expect(panel.getByTestId("book-mark")).toHaveCount(0);

    await page.getByRole("button", { name: text["Tab.NewTab"], exact: true }).click();
    const row = page.locator('[data-kind="book"]');
    await expect(row).toContainText(info.title);
    await expect(row).toContainText("Page 2 of 2");
    await expect(page.locator("[data-home-library]")).toBeVisible();
    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await expect(page.locator("[data-home-library]")).toHaveScreenshot("home-recent-book.png");
    await row.click();
    await expect(page.getByTestId("book-page-number")).toHaveValue("2");
});

test("Select diagram reads a drawn box, and says so when the box holds no diagram", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(
        scenario([
            { status: "noDiagram" },
            {
                status: "diagram",
                diagram: { area: DIAGRAM_AREA, placement: PLACEMENT, confidence: 0.6 },
            },
        ]),
    );
    await openBook(page);
    const panel = page.getByTestId("book-panel");
    await panel.getByTestId("book-select-diagram").click();
    await expect(panel.getByTestId("book-select-hint")).toHaveText(text["Book.SelectDiagramHint"]);
    const layer = panel.getByTestId("book-select-layer").first();
    const box = (await layer.boundingBox())!;

    async function drawBox(x0: number, y0: number, x1: number, y1: number) {
        await page.mouse.move(box.x + box.width * x0, box.y + box.height * y0);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * x1, box.y + box.height * y1, { steps: 4 });
        await page.mouse.up();
    }

    await drawBox(0.1, 0.05, 0.5, 0.15);
    await expect(panel.getByText(text["Book.NoDiagramInBox"], { exact: true })).toBeVisible();

    await drawBox(0.25, 0.24, 0.75, 0.62);
    const dialog = page.getByRole("dialog", { name: text["Book.Dialog.Title"] });
    await expect(dialog).toBeVisible();
    // A low-confidence reading asks for a check against the book.
    await expect(dialog.getByTestId("book-diagram-low-confidence")).toBeVisible();
    const calls = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) => call.command === "book_recognize_region")
            .map((call) => call.args as { page: number; area: { x0: number; y0: number } }),
    );
    expect(calls).toHaveLength(2);
    expect(calls[1]!.page).toBe(1);
    expect(calls[1]!.area.x0).toBeGreaterThan(200);
    expect(calls[1]!.area.y0).toBeGreaterThan(200);
});

test("with an AI connection the book's moves are read and become the game, unclear ones as comments", async ({
    page,
    mockScenario,
}) => {
    const fen = `${PLACEMENT} w KQ - 0 1`;
    const moves: BookMoves = {
        fen,
        unclearAtStart: [],
        line: [
            {
                san: "c5",
                unclear: [],
                variations: [[{ san: "cxd5", unclear: [], variations: [] }]],
            },
            { san: "b6", unclear: ["Bxf7"], variations: [] },
        ],
    };
    const tokens: Token[] = [
        { type: "Header", value: { tag: "SetUp", value: "1" } },
        { type: "Header", value: { tag: "FEN", value: fen } },
        { type: "San", value: "c5" },
        { type: "ParenOpen" },
        { type: "San", value: "cxd5" },
        { type: "ParenClose" },
        { type: "San", value: "b6" },
        { type: "Comment", value: "Unclear in the book: Bxf7" },
        { type: "Outcome", value: "*" },
    ];
    await mockScenario({
        commands: {
            ...scoresheetPhotoCommands(),
            ...scenario().commands,
            coach_read_book_moves: { result: moves },
            lex_pgn: { result: tokens },
        },
    });
    await openBook(page);
    await page
        .getByTestId("book-panel")
        .getByRole("button", { name: text["Book.OpenDiagram"] })
        .first()
        .click();
    const dialog = page.getByRole("dialog", { name: text["Book.Dialog.Title"] });
    await dialog
        .getByTestId("book-diagram-side")
        .getByText(text["Fen.White"], { exact: true })
        .click();
    await dialog.getByRole("button", { name: /^AI model: / }).click();
    await page.getByRole("textbox", { name: "Model" }).click();
    await page.getByRole("option", { name: "Vision Model" }).click();
    await dialog.getByText(text["Book.Dialog.Title"], { exact: true }).click();

    await dialog.getByTestId("book-diagram-analyse-moves").click();
    const notice = page.getByRole("dialog", { name: text["Book.Notice.Title"] });
    await expect(notice).toContainText("Local vision");
    await notice.getByRole("button", { name: text["Book.Notice.Accept"], exact: true }).click();
    await expect(dialog).toHaveCount(0);

    const calls = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) => ["coach_read_book_moves", "lex_pgn"].includes(call.command)),
    );
    const read = calls.find((call) => call.command === "coach_read_book_moves")!.args as {
        input: { pages: string[]; diagram: unknown; fen: string };
    };
    expect(read.input.fen).toBe(fen);
    expect(read.input.pages).toHaveLength(1);
    expect(read.input.diagram).toEqual(DIAGRAM_AREA);
    const pgn = (calls.find((call) => call.command === "lex_pgn")!.args as { pgn: string }).pgn;
    expect(pgn).toContain("1. c5 ( 1. cxd5 ) 1... b6 {Unclear in the book: Bxf7} *");
    await expect(page.locator("#bottomRight")).toContainText("b6");
    await expect(page.locator("#bottomRight")).toContainText("Unclear in the book: Bxf7");
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("book-moves-game.png");
});
