import type { Locator, Page } from "@playwright/test";
import type { Token } from "../src/bindings/generated";
import {
    chooseBoardMoreAction,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    pgnFileCommands,
    selectFilesTreeRow,
    test,
    waitForFontsSettled,
    type MockScenario,
} from "./fixtures";

// An annotated game: header, a comment, a variation, a diagram mark, saved evaluations and NAGs.
const tokens: Token[] = [
    { type: "Header", value: { tag: "Event", value: "Club Championship" } },
    { type: "Header", value: { tag: "Round", value: "5" } },
    { type: "Header", value: { tag: "White", value: "Anna" } },
    { type: "Header", value: { tag: "WhiteElo", value: "1850" } },
    { type: "Header", value: { tag: "Black", value: "Ben" } },
    { type: "Header", value: { tag: "Result", value: "1-0" } },
    { type: "San", value: "e4" },
    { type: "Comment", value: "[%eval 0.3] The most direct start." },
    { type: "San", value: "e5" },
    { type: "Comment", value: "[%eval 0.4]" },
    { type: "ParenOpen" },
    { type: "San", value: "c5" },
    { type: "Comment", value: "The Sicilian is the main alternative." },
    { type: "ParenClose" },
    { type: "San", value: "Nf3" },
    { type: "Nag", value: "$1" },
    { type: "Comment", value: "[%eval 0.5] [#] The knight attacks e5." },
    { type: "San", value: "Nc6" },
    { type: "Outcome", value: "1-0" },
];

const printDocument = (page: Page) => page.locator("body > [data-print-document]");
/** What prints: the page boxes, never the copy of the game laid out out of view for measuring. */
const printedPages = (page: Page) => printDocument(page).locator("[data-print-page]");

/** Opens a file whose one game lexes to `gameTokens`, from the library. */
async function openGame(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    gameTokens: Token[],
) {
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
            lex_pgn: { pgnTokens: { [filesWorkspaceFixture.pgnGame]: gameTokens } },
        }),
    });
    await page.addInitScript(() => localStorage.setItem("letters", JSON.stringify("letters")));
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(page).toHaveURL("/");
}

const zoomOf = (locator: Locator) =>
    locator.evaluate((element) => Number(getComputedStyle(element).zoom));

async function openPrintDialog(page: Page) {
    await chooseBoardMoreAction(page, /^Print…/);
    const dialog = page.getByRole("dialog", { name: "Print game", exact: true });
    await expect(dialog).toBeVisible();
    return dialog;
}

/** The computed board background behind a diagram's squares. */
const boardBackground = (page: Page, selector: string) =>
    page.evaluate((selector) => {
        const style = getComputedStyle(document.querySelector(`${selector} cg-board`)!);
        return { image: style.backgroundImage, blend: style.backgroundBlendMode };
    }, selector);

for (const scheme of ["light", "dark"] as const) {
    test(`print-game: the ⋯ menu prints the annotated game alone on paper (${scheme})`, async ({
        page,
        mockScenario,
    }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.addInitScript(
            (scheme) => localStorage.setItem("mantine-color-scheme", scheme),
            scheme,
        );
        await openGame(page, mockScenario, tokens);
        await expect(page.locator("#bottomRight [data-notation-diagram]")).toHaveCount(1);
        const notation = page.locator("#bottomRight");

        // Before any print, printing the page shows the page as it is.
        await page.emulateMedia({ media: "print", colorScheme: scheme });
        await expect(notation).toBeVisible();
        await page.emulateMedia({ media: "screen", colorScheme: scheme });

        const dialog = await openPrintDialog(page);
        const evaluations = dialog.getByRole("checkbox", {
            name: "Include engine evaluations",
            exact: true,
        });
        await expect(evaluations).not.toBeChecked();
        // The preview shows the pages as they print, and follows the options.
        const preview = dialog.locator("[data-print-preview]");
        await expect(preview.locator("[data-print-page]")).toHaveCount(1);
        await expect(preview.locator("[data-print-page]")).toContainText("1...c5");
        await dialog.getByRole("switch", { name: "Variations", exact: true }).click();
        await expect(preview.locator("[data-print-page]")).not.toContainText("1...c5");
        await dialog.getByRole("switch", { name: "Variations", exact: true }).click();
        await expect(preview.locator("[data-print-page]")).toContainText("1...c5");
        await expect(dialog.locator("[data-print-page-count]")).toHaveText("1 printed page");
        await evaluations.check();
        await dialog.getByRole("button", { name: "Print", exact: true }).click();
        await expect(dialog).toHaveCount(0);

        await expect
            .poll(
                async () =>
                    (await page.evaluate(() => window.__E2E_TAURI__.invocations())).filter(
                        ({ command }) => command === "print_webview",
                    ).length,
            )
            .toBe(1);

        // On screen the document stays out of view, laid out so its board has its size.
        const host = printDocument(page);
        await expect(host).toHaveCount(1);
        const screenBox = (await host.boundingBox())!;
        expect(screenBox.x + screenBox.width).toBeLessThanOrEqual(0);
        await expect(notation).toBeVisible();
        // The on-screen diagram keeps the user's board theme while the print document is mounted.
        const screenBoard = await boardBackground(page, "#bottomRight [data-notation-diagram]");
        expect(screenBoard.image).not.toContain("gray.svg");
        await expect(notation.locator("[data-notation-diagram]")).not.toContainText("to move");

        // On paper only the document shows.
        await page.emulateMedia({ media: "print", colorScheme: scheme });
        await expect(notation).toBeHidden();
        await expect(host).toBeVisible();
        const paper = printedPages(page);
        await expect(paper).toHaveCount(1);
        await expect(paper).toContainText("Anna (1850) – Ben");
        await expect(paper).toContainText("The Sicilian is the main alternative.");
        await expect(paper).toContainText("The knight attacks e5.");
        await expect(paper).toContainText("+0.5");
        await expect(paper.locator("[data-print-footer]")).toHaveText("1 / 1");
        await expect(paper.locator("[data-print-diagram]")).toHaveCount(1);
        await expect(paper.locator("[data-print-board]")).toBeVisible();
        // The copy laid out for measuring never prints.
        await expect(host.locator("[data-print-measure]")).toBeHidden();
        // Paper diagrams: the neutral grey board, one layer, and the side to move after 2.Nf3.
        const paperBoard = await page.evaluate(() => {
            const board = document.querySelector("[data-print-page] [data-print-board]")!;
            const style = getComputedStyle(board);
            return { image: style.backgroundImage, blend: style.backgroundBlendMode };
        });
        expect(paperBoard.image).toContain("gray.svg");
        expect(paperBoard.image).not.toContain(",");
        expect(paperBoard.blend).toBe("normal");
        await expect(paper.locator("[data-print-side-to-move]")).toHaveText("Black to move");
        // Variation moves stand apart from the muted comment prose around them.
        const ink = await page.evaluate(() => {
            const moves = [...document.querySelectorAll("[data-print-page] [data-print-move]")];
            const parts = (text: string) => {
                const move = moves.find((element) => element.textContent?.startsWith(text))!;
                const [number, san] = [...move.children].map((part) => getComputedStyle(part));
                return { number: number.color, san: san.color, weight: san.fontWeight };
            };
            const comment = [...document.querySelectorAll("[data-print-page] *")].find(
                (element) =>
                    element.children.length === 0 &&
                    element.textContent === "The Sicilian is the main alternative.",
            )!;
            return {
                variation: parts("1...c5"),
                main: parts("2.Nf3"),
                comment: getComputedStyle(comment).color,
            };
        });
        expect(ink.variation).toEqual({
            number: "rgb(68, 68, 68)",
            san: "rgb(0, 0, 0)",
            weight: "500",
        });
        expect(ink.main.weight).toBe("600");
        expect(ink.comment).toBe("rgb(68, 68, 68)");
        const textColor = await page.evaluate(
            () => getComputedStyle(document.querySelector("[data-print-page]")!).color,
        );
        expect(textColor).toBe("rgb(0, 0, 0)");

        await waitForFontsSettled(page);
        await expect(page).toHaveScreenshot(`print-game-${scheme}.png`, { fullPage: true });
        await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(
            0,
        );
    });
}

/** The same game, ended at 1...e5 with analysis after it: the game-end line has a second row. */
const endedTokens = tokens.map((token) =>
    token.type === "Comment" && token.value === "[%eval 0.4]"
        ? { ...token, value: "[%gameend]" }
        : token,
);
/** The app's comment size at 100 %, in pixels. */
const SCREEN_COMMENT_PX = 14;
const PX_PER_PT = 96 / 72;
/** `--mantine-font-size-xs` on paper (PrintDocument.module.css). */
const PRINT_XS_EM = 0.85;

for (const { fontSize, ended } of [
    { fontSize: 100, ended: true },
    { fontSize: 150, ended: false },
]) {
    test(`print-game: comments and the ${ended ? "game end" : "result"} print at the chosen text size (app font size ${fontSize} %)`, async ({
        page,
        mockScenario,
    }) => {
        await page.addInitScript(
            (fontSize) => localStorage.setItem("font-size", JSON.stringify(fontSize)),
            fontSize,
        );
        await openGame(page, mockScenario, ended ? endedTokens : tokens);
        const sizeOf = (locator: Locator) =>
            locator.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
        const screenComment = page
            .locator("#bottomRight")
            .getByText("The most direct start.", { exact: true });
        const screenSize = (SCREEN_COMMENT_PX * fontSize) / 100;
        expect(await sizeOf(screenComment)).toBeCloseTo(screenSize, 1);

        if (!ended) {
            // A file with a result opens with its last move as the game end; without that mark
            // the result prints on its own.
            await page
                .locator("#bottomRight")
                .getByRole("button", { name: "Nc6", exact: true })
                .click({ button: "right" });
            await page.getByRole("menuitem", { name: "Clear game end", exact: true }).click();
        }
        const dialog = await openPrintDialog(page);
        const printed = dialog.locator("[data-print-preview] [data-print-page]").first();
        // The point sizes of TEXT_SIZE in PrintDocument.tsx.
        for (const [option, points] of [
            ["Small", 9],
            ["Large", 11.5],
        ] as const) {
            await dialog
                .getByRole("radiogroup", { name: "Text size", exact: true })
                .locator("label[for]")
                .filter({ hasText: option })
                .click();
            const textSize = points * PX_PER_PT;
            const move = printed.locator("[data-print-move]").first();
            await expect.poll(() => sizeOf(move)).toBeCloseTo(textSize, 1);
            const comment = (text: string) => printed.getByText(text, { exact: true });
            expect(await sizeOf(comment("The most direct start."))).toBeCloseTo(textSize, 1);
            // A comment in a side line takes the size of that line (`.variation`).
            const variationSize = await sizeOf(
                printed.locator("[data-print-move]").filter({ hasText: "1...c5" }),
            );
            expect(variationSize).toBeLessThan(textSize);
            expect(await sizeOf(comment("The Sicilian is the main alternative."))).toBeCloseTo(
                variationSize,
                1,
            );
            if (ended) {
                const lines = printed.locator("[data-notation-game-end] > *");
                await expect(lines).toHaveCount(2);
                expect(await sizeOf(lines.first())).toBeCloseTo(textSize, 1);
                expect(await sizeOf(lines.last())).toBeCloseTo(textSize * PRINT_XS_EM, 1);
            } else {
                const result = printed.locator("[data-notation-result]");
                expect(await sizeOf(result)).toBeCloseTo(textSize, 1);
            }
        }
        // The notation on screen keeps the app's own size.
        expect(await sizeOf(screenComment)).toBeCloseTo(screenSize, 1);
    });
}

/**
 * A long annotated game: knight moves out and back (always legal), a long comment on every White
 * move and a diagram mark on every eighth, enough for several pages of two columns.
 */
function longGameTokens(): Token[] {
    const tokens: Token[] = [
        { type: "Header", value: { tag: "White", value: "Anna" } },
        { type: "Header", value: { tag: "Black", value: "Ben" } },
        { type: "Header", value: { tag: "Result", value: "1/2-1/2" } },
    ];
    const cycle = ["Nf3", "Nf6", "Ng1", "Ng8"];
    for (let ply = 0; ply < 160; ply++) {
        tokens.push({ type: "San", value: cycle[ply % 4] });
        if (ply % 2 === 0) {
            const diagram = ply % 16 === 0 ? "[#] " : "";
            tokens.push({
                type: "Comment",
                value: `${diagram}Move ${ply / 2 + 1}: the knight goes out and comes back, a quiet manoeuvre that keeps every option open and waits for the opponent to commit first.${ply % 16 === 4 ? "\n\nA second paragraph follows." : ""}`,
            });
        }
    }
    tokens.push({ type: "Outcome", value: "1/2-1/2" });
    return tokens;
}

test("print-game: a long game prints on numbered pages of two columns, diagrams never split", async ({
    page,
    mockScenario,
}) => {
    // One long scenario: 24 to 45.1 s in WebKit on green hosted runners, and red at the global 45 s
    // on a slower one (Test run 52130850732, f-20261227-05).
    test.slow();
    await openGame(page, mockScenario, longGameTokens());

    let dialog = await openPrintDialog(page);
    await waitForFontsSettled(page);
    // At every display scale the preview's sheets fill the frame the preview scrolls.
    const pixelRatio = await page.evaluate(() => window.devicePixelRatio);
    await expect
        .poll(() =>
            dialog.locator("[data-print-preview-pages]").evaluate((pages) => {
                const drawn = pages.getBoundingClientRect();
                const frame = pages.parentElement!.getBoundingClientRect();
                return Math.max(
                    Math.abs(pages.scrollWidth - pages.clientWidth),
                    Math.abs(drawn.width - frame.width),
                    Math.abs(drawn.height - frame.height),
                );
            }),
        )
        .toBeLessThanOrEqual(1);
    const previewZoom = await zoomOf(dialog.locator("[data-print-paged]"));
    await dialog.getByRole("button", { name: "Print", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // On screen a CSS pixel of the document is a whole number of device pixels, so WebKit rounds
    // its line heights as it does on paper; on paper the document has its own size.
    expect(previewZoom * pixelRatio).toBeCloseTo(Math.ceil(pixelRatio), 3);
    const printed = printDocument(page).locator("[data-print-paged]");
    expect(await zoomOf(printed)).toBe(previewZoom);
    // Its text has line heights of whole CSS pixels and a tenth, and small text under a diagram its
    // own; the gap under a comment's paragraph is the stylesheet's 20 CSS pixels.
    const text = await printed.evaluate((paged) => {
        const style = (selector: string) =>
            getComputedStyle(paged.querySelector(`[data-print-page] ${selector}`)!);
        const lineHeight = (selector: string) => Number.parseFloat(style(selector).lineHeight);
        return {
            sideToMove: lineHeight("[data-print-side-to-move]"),
            moves: lineHeight("[data-print-row] :has(> [data-print-move])"),
            lineHeights: [
                "[data-print-header] h1",
                "[data-print-header] p",
                "[data-print-row] :has(> [data-print-move])",
                "[data-print-row] p",
                "[data-print-side-to-move]",
            ].map((selector) => lineHeight(selector) % 1),
            gap: Number.parseFloat(style("[data-print-row] p").marginBottom),
        };
    });
    for (const fraction of text.lineHeights) expect(fraction).toBeCloseTo(0.1, 2);
    expect(text.sideToMove).toBeLessThan(text.moves);
    expect(text.gap).toBeCloseTo(20, 1);
    await page.emulateMedia({ media: "print" });
    expect(await zoomOf(printed)).toBe(1);
    const pages = printedPages(page);
    const count = await pages.count();
    expect(count).toBeGreaterThan(1);
    for (let index = 0; index < count; index++) {
        const current = pages.nth(index);
        await expect(current.locator("[data-print-footer]")).toContainText(
            `${index + 1} / ${count}`,
        );
        if (index > 0)
            await expect(current.locator("[data-print-footer]")).toContainText("Anna – Ben");
        else await expect(current.locator("[data-print-footer]")).not.toContainText("Anna");
        if (index < count - 1) await expect(current.locator("[data-print-column]")).toHaveCount(2);
    }
    // Every page but the last ends in a page break, and no column runs into its page's footer.
    const fit = await page.evaluate(() =>
        [...document.querySelectorAll("[data-print-document] [data-print-page]")].map((current) => {
            const footer = current.querySelector("[data-print-footer]")!.getBoundingClientRect();
            const columns = [...current.querySelectorAll("[data-print-column]")].map(
                (column) => column.getBoundingClientRect().bottom,
            );
            return {
                breakAfter: getComputedStyle(current.parentElement!).breakAfter,
                contain: getComputedStyle(current).contain,
                clear: columns.every((bottom) => bottom <= footer.top + 0.5),
            };
        }),
    );
    expect(fit.map((current) => current.breakAfter)).toEqual([
        ...Array<string>(count - 1).fill("page"),
        "auto",
    ]);
    expect(fit.every((current) => current.clear)).toBe(true);
    // WebKitGTK breaks the rows inside a page box at the sheet's edge unless the box is contained.
    expect(new Set(fit.map((current) => current.contain))).toEqual(new Set(["size"]));
    // The game header prints once, on the first page.
    await expect(printDocument(page).locator("[data-print-page] [data-print-header]")).toHaveCount(
        1,
    );

    // Emulated print keeps the screen's pixel snapping, which paper has not: at a fractional scale
    // only the screen layout, the one measured, has the geometry of the paper.
    if (!Number.isInteger(pixelRatio)) await page.emulateMedia({ media: "screen" });
    // Every diagram that shows in a column lies wholly inside it, never cut by its edge.
    const cut = await page.evaluate(() => {
        const problems: string[] = [];
        let shown = 0;
        for (const column of document.querySelectorAll("[data-print-page] [data-print-column]")) {
            const box = column.getBoundingClientRect();
            for (const diagram of column.querySelectorAll("[data-print-diagram]")) {
                const rect = diagram.getBoundingClientRect();
                const overlaps = rect.bottom > box.top && rect.top < box.bottom;
                if (!overlaps) continue;
                shown++;
                if (rect.top < box.top - 0.5 || rect.bottom > box.bottom + 0.5) {
                    problems.push(`${rect.top}-${rect.bottom} in ${box.top}-${box.bottom}`);
                }
            }
        }
        return { problems, shown };
    });
    expect(cut.problems).toEqual([]);
    expect(cut.shown).toBe(10);

    // Every row sits in its column where the flow was measured: the rows before a column are not
    // rendered in it, and no margin of its first row moves the rest.
    await page.emulateMedia({ media: "screen" });
    const placement = await page.evaluate(() => {
        const host = document.querySelector("[data-print-document]")!;
        const measure = host.querySelector("[data-print-measure]")!;
        const flowTop = measure.getBoundingClientRect().top;
        const measured = [...measure.querySelectorAll("[data-print-row]")];
        const extents = new Map(
            measured.map((row) => {
                const { top, bottom } = row.getBoundingClientRect();
                return [row.textContent, { top: top - flowTop, bottom: bottom - flowTop }];
            }),
        );
        const shown = new Set<string | null>();
        let sliceStart = 0;
        let rendered = 0;
        let largestShift = 0;
        let missing = 0;
        for (const column of host.querySelectorAll("[data-print-page] [data-print-column]")) {
            const box = column.getBoundingClientRect();
            const inColumn = new Set<string | null>();
            for (const row of column.querySelectorAll("[data-print-row]")) {
                rendered++;
                inColumn.add(row.textContent);
                shown.add(row.textContent);
                const top = row.getBoundingClientRect().top - box.top + sliceStart;
                largestShift = Math.max(
                    largestShift,
                    Math.abs(top - extents.get(row.textContent)!.top),
                );
            }
            const sliceEnd = sliceStart + box.height;
            for (const [text, { top, bottom }] of extents) {
                const overlaps = top < sliceEnd - 0.5 && bottom > sliceStart + 0.5;
                if (overlaps && !inColumn.has(text)) missing++;
            }
            sliceStart = sliceEnd;
        }
        return {
            measured: measured.length,
            distinct: extents.size,
            shown: shown.size,
            rendered,
            largestShift,
            missing,
        };
    });
    // Each row's text names its moves and comment, so it identifies the row.
    expect(placement.distinct).toBe(placement.measured);
    expect(placement.shown).toBe(placement.measured);
    expect(placement.rendered).toBeLessThan(2 * placement.measured);
    // Under a CSS pixel: WebKit snaps boxes to device pixels, and the cuts lie between the lines.
    expect(placement.largestShift).toBeLessThan(1);
    // A row cut by a column's end shows in both columns.
    expect(placement.missing).toBe(0);

    // One column takes more pages.
    dialog = await openPrintDialog(page);
    // Mantine's segment input is visually hidden; its label is what the user clicks.
    await dialog.locator("label[for]").filter({ hasText: /^1$/ }).click();
    await expect(
        dialog
            .locator("[data-print-preview] [data-print-page]")
            .first()
            .locator("[data-print-column]"),
    ).toHaveCount(1);
    await dialog.getByRole("button", { name: "Print", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.emulateMedia({ media: "print" });
    await expect.poll(async () => await printedPages(page).count()).toBeGreaterThan(count);
    await expect(printedPages(page).first().locator("[data-print-column]")).toHaveCount(1);
});
