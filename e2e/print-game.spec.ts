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
        await expect(host).toContainText("Anna (1850) – Ben");
        await expect(host).toContainText("The Sicilian is the main alternative.");
        await expect(host).toContainText("The knight attacks e5.");
        await expect(host).toContainText("+0.5");
        await expect(host.locator("[data-print-diagram]")).toHaveCount(1);
        await expect(host.locator("[data-print-diagram] cg-board")).toBeVisible();
        // Paper diagrams: the neutral grey board, one layer, and the side to move after 2.Nf3.
        const paperBoard = await boardBackground(
            page,
            "[data-print-document] [data-print-diagram]",
        );
        expect(paperBoard.image).toContain("gray.svg");
        expect(paperBoard.image).not.toContain(",");
        expect(paperBoard.blend).toBe("normal");
        await expect(host.locator("[data-print-side-to-move]")).toHaveText("Black to move");
        // Variation moves stand apart from the muted comment prose around them.
        const ink = await page.evaluate(() => {
            const moves = [...document.querySelectorAll("[data-print-document] [data-print-move]")];
            const parts = (text: string) => {
                const move = moves.find((element) => element.textContent?.startsWith(text))!;
                const [number, san] = [...move.children].map((part) => getComputedStyle(part));
                return { number: number.color, san: san.color, weight: san.fontWeight };
            };
            const comment = [...document.querySelectorAll("[data-print-document] *")].find(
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
            () => getComputedStyle(document.querySelector("[data-print-document] article")!).color,
        );
        expect(textColor).toBe("rgb(0, 0, 0)");

        await waitForFontsSettled(page);
        await expect(page).toHaveScreenshot(`print-game-${scheme}.png`, { fullPage: true });
        await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(
            0,
        );
    });
}
