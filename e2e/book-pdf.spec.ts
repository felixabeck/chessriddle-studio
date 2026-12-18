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

function scenario(regions: RegionReading[] = []): MockScenario {
    return {
        commands: {
            book_open: { result: info },
            book_info: { result: info },
            book_render_page: { result: page },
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
    expect((await activeWorkspaceTab(page))?.book).toEqual({ handle: info.handle, page: 1 });
    await expect(panel).toBeVisible();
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
