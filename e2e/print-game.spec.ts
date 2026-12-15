import type { Page } from "@playwright/test";
import type { Token } from "../src/bindings/generated";
import {
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    pgnFileCommands,
    selectFilesTreeRow,
    test,
    waitForFontsSettled,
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
        await mockScenario({
            commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
                ...pgnFileCommands,
                lex_pgn: { pgnTokens: { [filesWorkspaceFixture.pgnGame]: tokens } },
            }),
        });
        await page.addInitScript((scheme) => {
            localStorage.setItem("mantine-color-scheme", scheme);
            localStorage.setItem("letters", JSON.stringify("letters"));
        }, scheme);
        await page.goto("/library");
        await page.getByRole("button", { name: "Choose folder", exact: true }).click();
        await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
        await page.getByRole("button", { name: "Open game", exact: true }).click();
        await expect(page).toHaveURL("/");
        await expect(page.locator("#bottomRight [data-notation-diagram]")).toHaveCount(1);
        const notation = page.locator("#bottomRight");

        // Before any print, printing the page shows the page as it is.
        await page.emulateMedia({ media: "print", colorScheme: scheme });
        await expect(notation).toBeVisible();
        await page.emulateMedia({ media: "screen", colorScheme: scheme });

        await page.getByRole("button", { name: "More actions", exact: true }).click();
        await page.getByRole("menuitem", { name: /^Print…/ }).click();
        const dialog = page.getByRole("dialog", { name: "Print game", exact: true });
        await expect(dialog).toBeVisible();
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
                value: `${diagram}Move ${ply / 2 + 1}: the knight goes out and comes back, a quiet manoeuvre that keeps every option open and waits for the opponent to commit first.`,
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
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
            lex_pgn: { pgnTokens: { [filesWorkspaceFixture.pgnGame]: longGameTokens() } },
        }),
    });
    await page.addInitScript(() => localStorage.setItem("letters", JSON.stringify("letters")));
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(page).toHaveURL("/");

    const print = async () => {
        await page.getByRole("button", { name: "More actions", exact: true }).click();
        await page.getByRole("menuitem", { name: /^Print…/ }).click();
        const dialog = page.getByRole("dialog", { name: "Print game", exact: true });
        await expect(dialog).toBeVisible();
        return dialog;
    };

    let dialog = await print();
    await waitForFontsSettled(page);
    await dialog.getByRole("button", { name: "Print", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await page.emulateMedia({ media: "print" });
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
                clear: columns.every((bottom) => bottom <= footer.top + 0.5),
            };
        }),
    );
    expect(fit.map((current) => current.breakAfter)).toEqual([
        ...Array<string>(count - 1).fill("page"),
        "auto",
    ]);
    expect(fit.every((current) => current.clear)).toBe(true);
    // The game header prints once, on the first page.
    await expect(printDocument(page).locator("[data-print-page] [data-print-header]")).toHaveCount(
        1,
    );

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

    // One column takes more pages.
    await page.emulateMedia({ media: "screen" });
    dialog = await print();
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
